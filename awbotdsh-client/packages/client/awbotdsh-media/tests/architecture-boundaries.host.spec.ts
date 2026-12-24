/**
 * 静态架构边界守卫：对照 docs/ARCHITECTURE.md（FROZEN v1.0）扫描 `src/` 的
 * import 关系、旧 `/api/drama` 字面量、`Drama*` 命名与 `result/output/product`
 * 同义字段。只读源码，不加载插件、不启动宿主。
 *
 * 存量迁移期的已知兼容项在下方各 ALLOW 表内逐条登记理由；新增代码不得再落进
 * 这些名单，否则测试失败并输出剩余清单。测试与 fixtures 不在扫描范围内。
 *
 * 规则来源：
 * 1. §2 契约层不含运行时/框架依赖；§11 旧接口只经兼容适配器保留。
 * 2. §2 入口 → 契约 → 应用 → 领域 → 端口 → 适配器单向依赖。
 * 3. §7 UI 只消费 typed SDK（`src/client/api`）与契约，不直连宿主实现。
 * 4/5. §5.1 旧 `/api/drama/*` 只在边界层做兼容，不得新增。
 * 6/7. §8 命名规范：禁用词 `drama`，`result/output/product` 统一为 `artifact`。
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, posix, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url))
const SRC_ROOT = join(PACKAGE_ROOT, 'src')

/** 一条静态违规：文件、行号、命中的说明符/标识符与原因。 */
interface Violation {
  readonly file: string
  readonly line: number
  readonly detail: string
  readonly reason: string
}

/** 一次解析得到的单文件事实。 */
interface ParsedSource {
  /** 包根相对的 POSIX 路径，例如 `src/api/http.ts`。 */
  readonly file: string
  readonly imports: ReadonlyArray<{ readonly specifier: string; readonly line: number }>
  /** 所有字符串字面量（含模板无插值），用于旧前缀扫描。 */
  readonly strings: ReadonlyArray<{ readonly value: string; readonly line: number }>
  /** 所有标识符文本，用于禁用词扫描。 */
  readonly identifiers: ReadonlyArray<{ readonly name: string; readonly line: number }>
  /** 字段/对象属性名，用于 Artifact 同义字段扫描。 */
  readonly properties: ReadonlyArray<{ readonly name: string; readonly line: number }>
}

function toPosix (path: string): string {
  return path.split(sep).join('/')
}

/** 递归收集 `src/` 下的脚本文件（`.ts`/`.tsx`/`.js`），排除类型声明与测试目录。 */
function collectSourceFiles (): string[] {
  const found: string[] = []
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const full = join(directory, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === 'tests' || entry.name === '__fixtures__') continue
        walk(full)
        continue
      }
      if (!/\.(?:ts|tsx|js)$/u.test(entry.name) || /\.d\.ts$/u.test(entry.name)) continue
      found.push(toPosix(relative(PACKAGE_ROOT, full)))
    }
  }
  walk(SRC_ROOT)
  return found.sort()
}

function scriptKindOf (file: string): ts.ScriptKind {
  if (file.endsWith('.tsx')) return ts.ScriptKind.TSX
  if (file.endsWith('.js')) return ts.ScriptKind.JS
  return ts.ScriptKind.TS
}

/** 用 TypeScript 语法树抽取事实：注释与普通文本不会误报。 */
function parseSource (file: string, text: string): ParsedSource {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKindOf(file))
  const imports: Array<{ specifier: string; line: number }> = []
  const strings: Array<{ value: string; line: number }> = []
  const identifiers: Array<{ name: string; line: number }> = []
  const properties: Array<{ name: string; line: number }> = []
  const lineOf = (node: ts.Node): number => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1

  const walk = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const specifier = node.moduleSpecifier
      if (specifier !== undefined && ts.isStringLiteral(specifier)) imports.push({ specifier: specifier.text, line: lineOf(specifier) })
    }
    if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      const expression = node.moduleReference.expression
      if (expression !== undefined && ts.isStringLiteral(expression)) imports.push({ specifier: expression.text, line: lineOf(expression) })
    }
    if (ts.isCallExpression(node)) {
      const argument = node.arguments[0]
      const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === 'require'
      if (argument !== undefined && (isDynamicImport || isRequire) && ts.isStringLiteral(argument)) {
        imports.push({ specifier: argument.text, line: lineOf(argument) })
      }
    }
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) strings.push({ value: node.text, line: lineOf(node) })
    if (ts.isIdentifier(node)) identifiers.push({ name: node.text, line: lineOf(node) })
    if (ts.isPropertySignature(node) || ts.isPropertyDeclaration(node) || ts.isPropertyAssignment(node)) {
      const name = node.name
      if (ts.isIdentifier(name) || ts.isStringLiteral(name)) properties.push({ name: name.text, line: lineOf(name) })
    }
    ts.forEachChild(node, walk)
  }
  walk(source)
  return { file, imports, strings, identifiers, properties }
}

function parseAll (files: Record<string, string>): ParsedSource[] {
  return Object.entries(files).map(([file, text]) => parseSource(file, text)).sort((left, right) => left.file.localeCompare(right.file))
}

function readAll (): ParsedSource[] {
  return collectSourceFiles().map(file => parseSource(file, readFileSync(join(PACKAGE_ROOT, file), 'utf8')))
}

/** 目录层级：`src/contract/x.ts` → `contract`；`src/service.ts` → `root`。 */
function layerOf (file: string): { readonly top: string; readonly isSrcRootFile: boolean } {
  const parts = file.split('/')
  if (parts[0] !== 'src') return { top: 'outside', isSrcRootFile: false }
  if (parts.length === 2) return { top: 'root', isSrcRootFile: true }
  return { top: parts[1] ?? '', isSrcRootFile: false }
}

/** 把相对说明符解析成 src 内（或 src 外）的包根相对路径，并去掉扩展名。 */
function resolveSpecifier (file: string, specifier: string): string {
  return posix.normalize(posix.join(posix.dirname(file), specifier)).replace(/\.(?:d\.ts|[cm]?[jt]sx?)$/u, '')
}

interface ImportRuleOptions {
  /** 允许的相对目标顶层目录，例如 `contract`。 */
  readonly allowedLayers: ReadonlySet<string>
  /** 允许的相对目标根文件（`src/<name>.ts`）。 */
  readonly allowedRootFiles?: ReadonlySet<string>
  /** 允许的裸说明符（框架/宿主包），按模式匹配。 */
  readonly allowedBare: ReadonlyArray<RegExp>
  /** 逐条登记的已知兼容 import：`文件 -> 说明符`。 */
  readonly exceptions?: ReadonlyMap<string, string>
  /** 规则说明，写进失败信息。 */
  readonly reason: string
}

function importViolations (parsed: ParsedSource, options: ImportRuleOptions): Violation[] {
  const violations: Violation[] = []
  const allowedRootFiles = options.allowedRootFiles ?? new Set<string>()
  for (const entry of parsed.imports) {
    const exception = options.exceptions?.get(`${parsed.file} -> ${entry.specifier}`)
    if (exception !== undefined) continue
    if (entry.specifier.startsWith('.')) {
      const target = resolveSpecifier(parsed.file, entry.specifier)
      const layer = layerOf(target)
      const allowedByLayer = layer.top !== 'outside' && options.allowedLayers.has(layer.top)
      const allowedByRootFile = layer.isSrcRootFile && allowedRootFiles.has(target.split('/')[1] ?? '')
      if (!allowedByLayer && !allowedByRootFile) {
        violations.push({
          file: parsed.file,
          line: entry.line,
          detail: `${entry.specifier} -> ${target}`,
          reason: options.reason,
        })
      }
      continue
    }
    if (!options.allowedBare.some(pattern => pattern.test(entry.specifier))) {
      violations.push({
        file: parsed.file,
        line: entry.line,
        detail: entry.specifier,
        reason: options.reason,
      })
    }
  }
  return violations
}

/** 规则 1：契约层只含类型与 schema，不依赖框架、Node 内置模块或其它层。 */
const CONTRACT_FRAMEWORK = /^(?:react|react-dom|electron|vue|svelte|zod|ag-psd|@deepseek-ai\/|@aipdd\/)/u

function contractViolations (sources: ParsedSource[]): Violation[] {
  const violations: Violation[] = []
  for (const parsed of sources) {
    if (layerOf(parsed.file).top !== 'contract') continue
    for (const entry of parsed.imports) {
      const isBare = !entry.specifier.startsWith('.')
      if (entry.specifier.startsWith('node:')) {
        violations.push({ file: parsed.file, line: entry.line, detail: entry.specifier, reason: 'contract 不得 import Node 内置模块（node:fs/node:http），契约层不含运行时 I/O（ARCHITECTURE §2）' })
        continue
      }
      if (isBare && CONTRACT_FRAMEWORK.test(entry.specifier)) {
        violations.push({ file: parsed.file, line: entry.line, detail: entry.specifier, reason: 'contract 不得 import 框架/宿主包（ARCHITECTURE §2）' })
        continue
      }
      if (isBare) {
        violations.push({ file: parsed.file, line: entry.line, detail: entry.specifier, reason: 'contract 只允许相对 import，共享 schema 必须留在契约层内部（ARCHITECTURE §2）' })
        continue
      }
      const target = resolveSpecifier(parsed.file, entry.specifier)
      if (layerOf(target).top !== 'contract') {
        violations.push({ file: parsed.file, line: entry.line, detail: `${entry.specifier} -> ${target}`, reason: 'contract 不得反向依赖 app/api/adapters，只允许同层相对 import（ARCHITECTURE §2）' })
      }
    }
  }
  return violations
}

/**
 * 契约之外的 HTTP 边界层（`src/api`）只搬运参数：
 * 允许相对目标 app/contract/api 与根 service.ts；Node 内置模块、宿主 web server、
 * panel host 与 jobs 投影是服务端边界自带的能力。
 */
const API_ALLOWED_LAYERS: ReadonlySet<string> = new Set(['api', 'app', 'contract'])
const API_ALLOWED_ROOT_FILES: ReadonlySet<string> = new Set(['service'])
const API_ALLOWED_BARE: ReadonlyArray<RegExp> = [
  /^node:/u,
  /^@deepseek-ai\/cordis$/u,
  /^@deepseek-ai\/dsh-host-webserver$/u,
  /^@deepseek-ai\/dsh-jobs$/u,
  /^@aipdd\/dsh-awbotdsh-host-kit$/u,
]
const API_IMPORT_EXCEPTIONS: ReadonlyMap<string, string> = new Map([
  // SSE 事件流直接读写任务事件日志（批次 3：事件先落盘再推帧），属于 api 层自己的投影。
  ['src/api/job-events.ts -> ../jobs/event-log.js', 'SSE 事件日志读取/重放（ARCHITECTURE_AUDIT 批次 3）'],
  ['src/api/v1-routes.ts -> ../jobs/event-log.js', 'v1 jobs/events 复用同一事件日志（批次 3）'],
  ['src/api/v1-routes.ts -> ../jobs-adapters.js', 'jobSummary 把宿主任务投影成契约 JobView（批次 3）'],
  // 素材签名令牌必须在 HTTP 边界校验，不能下移。
  ['src/api/asset-routes.ts -> ../assets/link.js', '素材外链令牌校验（HMAC/TTL）在 HTTP 边界完成'],
])

function apiViolations (sources: ParsedSource[]): Violation[] {
  const violations: Violation[] = []
  for (const parsed of sources) {
    if (layerOf(parsed.file).top !== 'api') continue
    violations.push(...importViolations(parsed, {
      allowedLayers: API_ALLOWED_LAYERS,
      allowedRootFiles: API_ALLOWED_ROOT_FILES,
      allowedBare: API_ALLOWED_BARE,
      exceptions: API_IMPORT_EXCEPTIONS,
      reason: 'src/api 只允许 app/service/contract/api 基础 import，不得 import client/panel 或其它领域实现（ARCHITECTURE §2）',
    }))
  }
  return violations
}

/** 规则 3：应用层不得 import `src/api`、`src/client` 或面板脚本。 */
function appViolations (sources: ParsedSource[]): Violation[] {
  const violations: Violation[] = []
  for (const parsed of sources) {
    if (layerOf(parsed.file).top !== 'app') continue
    for (const entry of parsed.imports) {
      const mentionsPanel = /(?:^|\/)panel(?:\/|$|\.)/u.test(entry.specifier)
      if (!entry.specifier.startsWith('.')) {
        if (mentionsPanel) {
          violations.push({ file: parsed.file, line: entry.line, detail: entry.specifier, reason: 'src/app 不得 import 面板脚本（ARCHITECTURE §7）' })
        }
        continue
      }
      const target = resolveSpecifier(parsed.file, entry.specifier)
      const layer = layerOf(target)
      if (layer.top === 'api' || layer.top === 'client' || layer.top === 'outside' || mentionsPanel) {
        violations.push({
          file: parsed.file,
          line: entry.line,
          detail: `${entry.specifier} -> ${target}`,
          reason: 'src/app 不得反向 import src/api、src/client 或面板（ARCHITECTURE §2/§7）',
        })
      }
    }
  }
  return violations
}

/**
 * 规则 4：客户端只允许 contract 与自身（含 `client/api` 这个 typed SDK），
 * 宿主实现（app/api/service/pipeline/toolbox/…）一律不可见；浏览器面也不得 import Node 内置模块。
 */
const CLIENT_ALLOWED_LAYERS: ReadonlySet<string> = new Set(['client', 'contract'])
const CLIENT_ALLOWED_BARE: ReadonlyArray<RegExp> = [
  /^react$/u,
  /^react-dom(?:\/.*)?$/u,
  /^ag-psd$/u,
  // 3D 导演台在浏览器里用 three 渲染场景、mediabunny 封装 MP4 运镜预览。
  /^three(?:\/.*)?$/u,
  /^mediabunny$/u,
  /^@deepseek-ai\/cordis$/u,
  /^@deepseek-ai\/dsh-client-/u,
  // 本仓库的「AI 处理」基座已并入 API 与平台连接插件（只给类型与数据面）。
  /^@aipdd\/dsh-awbotdsh-api-link(?:\/.*)?$/u,
]
/** 宿主实现顶层目录：出现即视为越界，用在失败信息里给出具体名字。 */
const HOST_TOP_LAYERS: ReadonlySet<string> = new Set([
  'app', 'api', 'pipeline', 'toolbox', 'comfyui', 'media', 'models', 'library', 'assets', 'story', 'jobs', 'tools',
])

function clientViolations (sources: ParsedSource[]): Violation[] {
  const violations: Violation[] = []
  for (const parsed of sources) {
    if (layerOf(parsed.file).top !== 'client') continue
    for (const entry of parsed.imports) {
      if (!entry.specifier.startsWith('.')) {
        if (entry.specifier.startsWith('node:')) {
          violations.push({ file: parsed.file, line: entry.line, detail: entry.specifier, reason: '客户端（浏览器面）不得 import Node 内置模块' })
          continue
        }
        if (!CLIENT_ALLOWED_BARE.some(pattern => pattern.test(entry.specifier))) {
          violations.push({ file: parsed.file, line: entry.line, detail: entry.specifier, reason: 'src/client 只允许 React/Cordis/ag-psd 与 dsh client 包；宿主实现不得进入浏览器面（ARCHITECTURE §7）' })
        }
        continue
      }
      const target = resolveSpecifier(parsed.file, entry.specifier)
      const layer = layerOf(target)
      const allowed = layer.top !== 'outside' && CLIENT_ALLOWED_LAYERS.has(layer.top)
      if (allowed) continue
      const hostHint = layer.top === 'outside'
        ? '目标在 src 之外（面板脚本或宿主包）'
        : layer.isSrcRootFile
          ? `宿主根文件 ${target}`
          : HOST_TOP_LAYERS.has(layer.top)
            ? `宿主实现 src/${layer.top}`
            : `src/${layer.top}`
      violations.push({
        file: parsed.file,
        line: entry.line,
        detail: `${entry.specifier} -> ${target}`,
        reason: `src/client 只允许 contract 与 client/api，不得 import ${hostHint}（ARCHITECTURE §2/§7）`,
      })
    }
  }
  return violations
}

/** 规则 5：旧 `/api/drama` 字面量只许留在兼容适配器与 SDK 的 paths 单点。 */
const LEGACY_PREFIX = '/api/drama'
const LEGACY_PREFIX_ALLOWED: ReadonlyArray<RegExp> = [
  /^src\/api\//u, // 旧前缀兼容适配器边界（ARCHITECTURE §5.1）
  /^src\/routes\.ts$/u, // 旧入口：注册 `/api/drama` 分发
  /^src\/contract\/http\.ts$/u, // LEGACY_DRAMA_API_PREFIX 唯一常量定义
]
const CLIENT_LEGACY_ALLOWED_FILE = 'src/client/api/paths.ts'

function legacyPrefixViolations (sources: ParsedSource[]): Violation[] {
  const violations: Violation[] = []
  for (const parsed of sources) {
    const filesAllow = LEGACY_PREFIX_ALLOWED.some(pattern => pattern.test(parsed.file))
      || parsed.file === CLIENT_LEGACY_ALLOWED_FILE
    if (filesAllow) continue
    for (const literal of parsed.strings) {
      if (!literal.value.includes(LEGACY_PREFIX)) continue
      const where = parsed.file.startsWith('src/client/')
        ? 'client 只能通过 src/client/api/paths.ts 引用旧前缀'
        : '旧 `/api/drama` 只允许兼容适配器存在，不得新增（ARCHITECTURE §5.1）'
      violations.push({ file: parsed.file, line: literal.line, detail: literal.value, reason: where })
    }
  }
  return violations
}

/**
 * 规则 6：`Drama*` 禁用词不再进入契约、typed SDK 与应用层新代码。
 *
 * 别名收口（ARCHITECTURE §8，内部主名 Creation）：`CreationSettings`/`CreationService`/
 * `CreationState`/`CreationKey`/`CreationLocales` 是主名；`DramaSettings`/`DramaService`/
 * `DramaLocales` 只在 `src/types.ts`、`src/service.ts`、`src/client/locales.ts` 与
 * `panel/locales.js` 作为 `@deprecated` 别名保留，新代码不得再以 Drama 命名。
 */
const BANNED_NAMES: ReadonlySet<string> = new Set(['DramaSettings', 'DramaService', 'DramaLocales'])
const BANNED_NAME_SCOPES: ReadonlyArray<RegExp> = [/^src\/contract\//u, /^src\/client\/api\//u, /^src\/app\//u]
const BANNED_NAME_ALLOW: ReadonlyMap<string, string> = new Map([
  // 旧 `src/types.ts` 的设置类型仍是应用层与用例的输入形状；迁移到 CreationSettings 前保留别名。
  ['src/app/deps.ts', 'DramaSettings 仍是应用层设置的输入形状（迁移期别名，待改用 CreationSettings）'],
  ['src/app/asset-service.ts', '素材用例沿用旧设置类型标注（迁移期，待改用 CreationSettings）'],
  ['src/app/system-service.ts', '系统用例沿用旧设置类型标注（迁移期，待改用 CreationSettings）'],
])

function bannedNameViolations (sources: ParsedSource[]): Violation[] {
  const violations: Violation[] = []
  for (const parsed of sources) {
    if (!BANNED_NAME_SCOPES.some(pattern => pattern.test(parsed.file))) continue
    if (BANNED_NAME_ALLOW.has(parsed.file)) continue
    const reported = new Set<string>()
    for (const identifier of parsed.identifiers) {
      if (!BANNED_NAMES.has(identifier.name)) continue
      const key = `${identifier.name}:${identifier.line}`
      if (reported.has(key)) continue
      reported.add(key)
      violations.push({ file: parsed.file, line: identifier.line, detail: identifier.name, reason: '禁用词 DramaSettings/DramaService/DramaLocales 不得进入 contract、client/api 与 app 新代码（ARCHITECTURE §8）' })
    }
  }
  return violations
}

/** 规则 7：`result/output/product` 不得继续充当 Artifact 同义字段。 */
const ARTIFACT_SYNONYM_KEYS: ReadonlySet<string> = new Set(['result', 'output', 'product', 'generatedFile'])
const ARTIFACT_SYNONYM_ALLOW: ReadonlyMap<string, string> = new Map([
  ['src/types.ts', 'Job.result 是宿主任务兼容记录的旧持久化字段（迁移期只读）'],
  ['src/toolbox/tasks.ts', 'ToolTask.result 为工具箱旧任务台账字段'],
  ['src/toolbox/result.ts', 'ToolOutcome.output 是工具执行摘要的契约字段名，不是 Artifact'],
  ['src/client/api/dto.ts', '旧适配器工具任务 DTO 的 result 字段（只读兼容）'],
  ['src/client/editor/ai.ts', '编辑器读取旧 AI 任务返回的 result（兼容）'],
  ['src/tools/comfyui/host/contracts.ts', 'GenerationRecord/NodeDef 镜像 ComfyUI 原始 schema'],
  ['src/tools/comfyui/host/state.ts', 'SavedTaskRecord 兼容既有磁盘记录'],
  ['src/tools/comfyui/host/completion-job.ts', 'JobOutcome.result 映射宿主任务结果'],
  ['src/tools/comfyui/host/runtime.ts', '任务结果投影沿用 ComfyUI 记录字段'],
  ['src/jobs-adapters.ts', 'LegacyJob 兼容读模型的结果投射'],
  ['src/library/artifact-sync.ts', '同步选项携带旧任务原始 result（迁移期）'],
  ['src/tools/comfyui/host/mcp.ts', 'JSON-RPC 响应包络的 result 字段（MCP 协议原样解码）'],
  ['src/tools/aipddcut/tools.ts', 'ToolOptions.output 是工具输出 schema 声明，不是产物'],
  ['src/harness/adapters/comfyui.ts', 'defineTool 的 output 是宿主工具 API 的输出 schema 字段，不是产物'],
  ['src/harness/adapters/kdenlive.ts', 'defineTool 的 output 是宿主工具 API 的输出 schema 字段，不是产物'],
  ['src/harness/adapters/obs-tools.ts', 'defineTool 的 output 是宿主工具 API 的输出 schema 字段，不是产物'],
])

function artifactSynonymViolations (sources: ParsedSource[]): Violation[] {
  const violations: Violation[] = []
  for (const parsed of sources) {
    if (ARTIFACT_SYNONYM_ALLOW.has(parsed.file)) continue
    const reported = new Set<string>()
    for (const property of parsed.properties) {
      if (!ARTIFACT_SYNONYM_KEYS.has(property.name)) continue
      const key = `${property.name}:${property.line}`
      if (reported.has(key)) continue
      reported.add(key)
      violations.push({ file: parsed.file, line: property.line, detail: property.name, reason: '统一使用 artifact；result/output/product 不得作为产物字段（ARCHITECTURE §3.1/§8）' })
    }
  }
  return violations
}

function describeViolations (violations: readonly Violation[]): string {
  return JSON.stringify(violations, null, 2)
}

describe('architecture boundaries (docs/ARCHITECTURE.md FROZEN v1.0)', () => {
  it('扫描范围覆盖 src 全部脚本，且解析器能读到依赖', () => {
    const sources = readAll()
    expect(sources.length).toBeGreaterThan(100)
    expect(sources.some(entry => entry.imports.length > 0)).toBe(true)
    expect(sources.some(entry => entry.file.startsWith('src/contract/'))).toBe(true)
  })

  it('规则 1：src/contract 不依赖框架、Node 内置模块或 app/api/adapters', () => {
    const violations = contractViolations(readAll())
    expect(violations, describeViolations(violations)).toEqual([])
  })

  it('规则 2：src/api 只 import app/service/contract/api 基础，不 import client/panel', () => {
    const violations = apiViolations(readAll())
    expect(violations, describeViolations(violations)).toEqual([])
  })

  it('规则 3：src/app 不 import src/api、src/client 或面板', () => {
    const violations = appViolations(readAll())
    expect(violations, describeViolations(violations)).toEqual([])
  })

  it('规则 4：src/client 只 import contract 与 client/api，不触碰宿主实现', () => {
    const violations = clientViolations(readAll())
    expect(violations, describeViolations(violations)).toEqual([])
  })

  it('规则 5：旧 `/api/drama` 字面量只留在兼容适配器与 client/api/paths', () => {
    const violations = legacyPrefixViolations(readAll())
    expect(violations, describeViolations(violations)).toEqual([])
  })

  it('规则 6：DramaSettings/DramaService/DramaLocales 只出现在已登记的兼容文件', () => {
    const sources = readAll()
    const violations = bannedNameViolations(sources)
    expect(violations, describeViolations(violations)).toEqual([])
    const locales = sources.flatMap(entry => entry.identifiers
      .filter(identifier => identifier.name === 'DramaLocales')
      .map(identifier => `${entry.file}:${identifier.line}`))
    expect(locales, 'DramaLocales 已移除，任何位置都不应再出现').toEqual([])
  })

  it('规则 6 别名：Creation* 内部主名存在，Drama* 旧名只留在别名文件', () => {
    const names = new Set(readAll().flatMap(entry => entry.identifiers.map(identifier => identifier.name)))
    for (const name of ['CreationSettings', 'CreationService', 'CreationState', 'CreationKey']) {
      expect(names.has(name), `内部主名 ${name} 应存在（ARCHITECTURE §8）`).toBe(true)
    }
    // 旧名的唯一定义点是别名文件本身，其余 src 代码不得再以 Drama* 命名。
    expect(names.has('DramaLocales'), 'DramaLocales 只允许存在于 panel/locales.js').toBe(false)
  })

  it('规则 7：result/output/product 同义字段只出现在已登记的兼容文件', () => {
    const violations = artifactSynonymViolations(readAll())
    expect(violations, describeViolations(violations)).toEqual([])
  })

  it('每条规则都能在 fixture 上抓到违规（守卫自检）', () => {
    const fixture = parseAll({
      'src/contract/bad.ts': [
        "import { readFileSync } from 'node:fs'",
        "import type { Thing } from '../api/http.js'",
        'export const read = readFileSync',
        'export type Alias = Thing',
        '',
      ].join('\n'),
      'src/api/bad.ts': [
        "import { value } from '../client/index.js'",
        'export const leak = value',
        '',
      ].join('\n'),
      'src/app/bad.ts': [
        "import { handler } from '../api/http.js'",
        'export const call = handler',
        '',
      ].join('\n'),
      'src/client/bad.ts': [
        "import { deps } from '../../app/deps.js'",
        "import { readFileSync } from 'node:fs'",
        'export const misuse = [deps, readFileSync]',
        '',
      ].join('\n'),
      'src/client/editor/bad.ts': "export const legacy = '/api/drama/state'\n",
      'src/app/bad-drama.ts': [
        'export interface Settings { readonly result?: unknown }',
        'export type Service = DramaService',
        '',
      ].join('\n'),
      'src/naming/bad.ts': 'export const artifact = { output: 1, product: 2 }\n',
    })
    expect(contractViolations(fixture).map(item => item.file)).toEqual(['src/contract/bad.ts', 'src/contract/bad.ts'])
    expect(apiViolations(fixture).map(item => item.file)).toEqual(['src/api/bad.ts'])
    expect(appViolations(fixture).map(item => item.file)).toEqual(['src/app/bad.ts'])
    expect(clientViolations(fixture).map(item => item.file)).toEqual(['src/client/bad.ts', 'src/client/bad.ts'])
    expect(legacyPrefixViolations(fixture).map(item => item.file)).toEqual(['src/client/editor/bad.ts'])
    expect(bannedNameViolations(fixture).map(item => item.file)).toEqual(['src/app/bad-drama.ts'])
    expect(artifactSynonymViolations(fixture).map(item => item.detail).sort()).toEqual(['output', 'product', 'result'])
  })

  it('allowlist 只登记确实存在的兼容项（防止名单腐烂）', () => {
    const sources = readAll()
    const files = new Set(sources.map(entry => entry.file))
    for (const file of [...BANNED_NAME_ALLOW.keys(), ...ARTIFACT_SYNONYM_ALLOW.keys()]) {
      expect(files.has(file), `allowlist 中的 ${file} 已不存在，请删除`).toBe(true)
    }
    const exceptions = [...API_IMPORT_EXCEPTIONS.keys()].map(key => key.split(' -> ')[0] ?? '')
    for (const file of exceptions) expect(files.has(file), `api 例外中的 ${file} 已不存在，请删除`).toBe(true)
  })
})
