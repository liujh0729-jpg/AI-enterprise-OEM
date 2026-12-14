#!/usr/bin/env node
/**
 * 智慧生态插件的架构守卫：扫描 src，按四条规则报告违规，供主线程挂在 check 链路里逐步清零。
 *
 * 规则：
 * 1. `src/api.ts` 只能有 `import type` / `export type ... from`，不得有运行时 import、require、
 *    动态 import 或 `export * from`：编译后 `lib/types/api.js` 不携带任何运行时依赖，独立插件才能直接加载它。
 * 2. `knowledge/narrow.ts` 与 `knowledge/device-binding.ts` 只给 knowledge 域内部用，其他目录
 *    （含根级装配文件）不得 import；等价能力在 `src/shared/` 已有公共实现。
 * 3. 域与域之间只能 import 对方显式声明的公共面 `src/<域>/public.ts`，不得深层 import 内部文件。
 *    公共面只做再导出，不写编排逻辑；域内部实现仍可自由拆分。
 * 4. 旧数据根路径字面量（`awbotdsh-marketing`、`awbotdsh-intelligent-work`、`awbotdsh-insight`）
 *    只允许出现在设置与迁移文件。只在字面量有路径语义时才报：同一行出现 path.join/resolve、
 *    homedir、DSH_HOME、文件系统调用，或赋值给 PATH/file/root/dir 类变量，或字面量后紧跟
 *    路径分隔符；后接 `-` 或 `:` 的长标识符（面板 id、消息命名空间）本来就不算数据根。
 *
 * 共享层不参与域归属，任何域都可以 import：`src/shared/**`、`src/capabilities/**`、
 * `src/core/**`、`src/client/**`（浏览器侧）、根级装配文件（`src/index.ts`、`src/service.ts`、
 * `src/routes.ts`、`src/settings.ts` 等）、`src/api.ts`、宿主包。
 *
 * 用法：
 *   node scripts/check-plugin-architecture.mjs            人类可读报告
 *   node scripts/check-plugin-architecture.mjs --json     结构化输出（CI / 工具消费）
 *   node scripts/check-plugin-architecture.mjs --strict   已登记例外也计为违规（看清零进度）
 *   node scripts/check-plugin-architecture.mjs --help     用法
 *
 * 退出码：存在未登记违规（或 `--strict` 下存在任何违规）为 1，否则为 0。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/scripts/check-plugin-architecture
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const SELF = fileURLToPath(import.meta.url)
const PLUGIN_ROOT = resolve(dirname(SELF), '..')
const SRC_DIR = join(PLUGIN_ROOT, 'src')

/** 不参与域归属的共享层目录：任何域都可以 import。 */
const SHARED_DIRS = new Set(['shared', 'capabilities', 'core', 'client'])

/**
 * 根级装配文件归域的例外：`assets-service.ts` / `assets-routes.ts` / `assets-tools.ts` 与
 * `src/assets/` 同属 assets 域，`analysis*.ts` 同属 analysis 域；其余根级文件（入口、服务装配、
 * 路由分发、设置）属共享装配层，不归域。
 */
const FILE_DOMAINS = [
  { domain: 'assets', prefixes: ['assets', 'assets-service', 'assets-routes', 'assets-tools'] },
  { domain: 'analysis', prefixes: ['analysis', 'analysis-service', 'analysis-store'] }
]

/** knowledge 域内部的受限模块：外部目录不得 import。 */
const KNOWLEDGE_INTERNALS = new Set(['knowledge/narrow', 'knowledge/device-binding'])

/** 旧数据根字面量。 */
const LEGACY_DATA_ROOTS = ['awbotdsh-marketing', 'awbotdsh-intelligent-work', 'awbotdsh-insight']

/** 设置与迁移文件是旧目录名的唯一边界，允许继续引用。 */
const LEGACY_ROOT_ALLOWED = /(^|\/)settings\.ts$|(^|\/)migrate(\/|$)|(^|\/)migration[^/]*\.ts$/i

/** 路径语义：路径拼接、主目录、环境根与文件系统调用。 */
const LEGACY_PATH_CALL = /\bpath\s*\.\s*(?:join|resolve|normalize|dirname|basename|relative)\s*\(|\b(?:join|resolve|normalize|dirname|basename|relative|homedir|readFile|writeFile|appendFile|mkdir|mkdtemp|stat|lstat|readdir|exists|access|rm|rmdir|rename|copyFile|cp|open|unlink|realpath|glob|createReadStream|createWriteStream)(?:Sync)?\s*\(/
const LEGACY_PATH_ENV = /\bDSH_HOME\b|\bprocess\s*\.\s*env\b|\bos\s*\.\s*homedir\b/

/** 赋值目标名是否像路径/目录：末尾是 PATH、FILE、ROOT、DIR、HOME 等词（camelCase 与下划线均可）。 */
const LEGACY_PATH_NAME = /(?:^|[^a-z])(?:path|file|root|dir|folder|home)(?:[^a-z]|$)/i

/** 字面量前紧跟的赋值目标名（`const dir =`、`dataDir:`、`root =`）。 */
function assignedName (prefix) {
  const match = /([A-Za-z0-9_$]+)\s*(?::[^=:]*)?[=:]\s*$/.exec(prefix)
  return match ? match[1] : null
}

/**
 * 该处的旧目录名是否按路径使用。只作为普通字符串常量（对外标识、槽位 id、消息命名空间、
 * 技能名）时不报，避免把非数据根标识符当成迁移债。
 * @param {string} masked 已抹掉注释的源码
 * @param {RegExpMatchArray} match 命中（`match[0]` 末尾即旧目录名）
 * @param {string} root 命中的旧目录名
 */
function hasPathSemantics (masked, match, root) {
  const rootStart = match.index + match[0].length - root.length
  const rootEnd = match.index + match[0].length
  const lineStart = masked.lastIndexOf('\n', match.index) + 1
  const lineEnd = masked.indexOf('\n', match.index)
  const line = masked.slice(lineStart, lineEnd === -1 ? masked.length : lineEnd)
  if (LEGACY_PATH_CALL.test(line) || LEGACY_PATH_ENV.test(line)) return true

  // 字面量前的开引号与空白不算赋值语法的一部分，先剥掉再取目标名。
  const name = assignedName(masked.slice(lineStart, rootStart).replace(/['"`\s]+$/, ' '))
  if (name && LEGACY_PATH_NAME.test(name)) return true

  // `'awbotdsh-insight/world.sqlite'` 或 `'/awbotdsh-insight'`：字面量本身就是路径片段。
  return /[\\/]$/.test(masked.slice(Math.max(0, rootStart - 2), rootStart)) ||
    /^[\\/]/.test(masked.slice(rootEnd))
}

const SCAN_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts']
const SKIP_DIRS = new Set(['node_modules', '.git'])

const RULE_TITLES = {
  'api-purity': 'api.ts 只允许类型 import',
  'knowledge-internal': 'knowledge 内部模块越界引用',
  'cross-domain': '域间深层 import',
  'legacy-data-root': '旧数据根字面量'
}

/**
 * 例外清单：当前为空。域间协作已全部收敛到 `src/<域>/public.ts` 公共面，
 * 非公共面的跨域深层 import 就是违规；确需临时保留时按 { rule, file } 或
 * { rule, from, to } + reason 登记，并在还清后立即删除。
 */
export const EXCEPTIONS = []

/** 统一成 posix 风格的插件根相对路径。 */
function relOf (absolute) {
  return relative(PLUGIN_ROOT, absolute).split(sep).join('/')
}

/** 收集 src 下的 TypeScript 源码；跳过声明文件与遗留的构建产物。 */
function listSources (dir) {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...listSources(full))
    else if (entry.name.endsWith('.d.ts')) continue
    else if (SCAN_EXTENSIONS.some((extension) => entry.name.endsWith(extension))) out.push(full)
  }
  return out.sort()
}

/** 把注释抹成空格（保留换行与字符串内容），避免注释里的示例被当成代码。 */
function maskComments (text) {
  let out = ''
  let quote = null
  let index = 0
  while (index < text.length) {
    const char = text[index]
    if (quote) {
      out += char
      if (char === '\\') {
        out += text[index + 1] ?? ''
        index += 2
        continue
      }
      if (char === quote) quote = null
      index += 1
      continue
    }
    if (char === '/' && text[index + 1] === '/') {
      while (index < text.length && text[index] !== '\n') {
        out += ' '
        index += 1
      }
      continue
    }
    if (char === '/' && text[index + 1] === '*') {
      while (index < text.length && !(text[index] === '*' && text[index + 1] === '/')) {
        out += text[index] === '\n' ? '\n' : ' '
        index += 1
      }
      out += '  '
      index += 2
      continue
    }
    if (char === '\'' || char === '"' || char === '`') quote = char
    out += char
    index += 1
  }
  return out
}

/** import / export 子句是否全为类型：`type X` 或 `{ type A, type B }`。 */
function isTypeOnlyClause (clause) {
  const trimmed = clause.trim()
  if (/^type\s/.test(trimmed)) return true
  if (!trimmed.startsWith('{')) return false
  const inner = trimmed.slice(1, trimmed.lastIndexOf('}'))
  const specifiers = inner.split(',').map((item) => item.trim()).filter(Boolean)
  return specifiers.length > 0 && specifiers.every((item) => /^type\s/.test(item))
}

/**
 * 抽取模块说明符：静态 import、export-from、副作用 import、动态 import、require。
 * 语句里的第一个引号就是模块说明符，因此跨行的 `import { ... } from 'x'` 也能命中。
 * @param {string} masked 已抹掉注释的源码
 * @returns {Array<{ specifier: string, line: number, kind: string }>}
 */
function extractImports (masked) {
  const items = []
  const lineOf = (offset) => masked.slice(0, offset).split('\n').length

  for (const match of masked.matchAll(/(?:^|[\n;}])\s*(import|export)\s+([^'";]*?)(['"])([^'"\n]+)\3/g)) {
    const [whole, keyword, clause, , specifier] = match
    const tail = clause.trim()
    if (keyword === 'export' && !/\bfrom$/.test(tail)) continue
    const kind = keyword === 'export'
      ? (isTypeOnlyClause(tail.replace(/\bfrom$/, '')) ? 'export-type' : 'export-from')
      : (tail === '' ? 'side-effect' : isTypeOnlyClause(tail) ? 'import-type' : 'import')
    items.push({ specifier, line: lineOf(match.index + whole.indexOf(keyword)), kind })
  }

  for (const match of masked.matchAll(/\b(import|require)\s*\(\s*(['"])([^'"\n]+)\2\s*\)/g)) {
    const kind = match[1] === 'require' ? 'require' : 'dynamic-import'
    items.push({ specifier: match[3], line: lineOf(match.index), kind })
  }

  const seen = new Set()
  return items.filter((item) => {
    const key = `${item.line}:${item.kind}:${item.specifier}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

const dirCache = new Map()
function isDirectoryInSrc (firstSegment) {
  if (!dirCache.has(firstSegment)) {
    let value = false
    try {
      value = statSync(join(SRC_DIR, firstSegment)).isDirectory()
    } catch {
      value = false
    }
    dirCache.set(firstSegment, value)
  }
  return dirCache.get(firstSegment)
}

/** 源码路径（插件根相对）所属的域；共享层与根级装配文件返回 null。 */
function domainOf (srcRelative) {
  const segments = srcRelative.split('/')
  if (segments[0] !== 'src' || segments.length < 2) return null
  const first = segments[1]
  if (segments.length > 2 && isDirectoryInSrc(first)) {
    return SHARED_DIRS.has(first) ? null : first
  }
  const basename = first.replace(/\.(ts|tsx|mts|cts|js|jsx)$/, '')
  return FILE_DOMAINS.find((entry) => entry.prefixes.includes(basename))?.domain ?? null
}

function isRelative (specifier) {
  return specifier.startsWith('./') || specifier.startsWith('../')
}

/** 把相对说明符解析成插件根相对路径；越出 src 的说明符返回 null。 */
function resolveSpecifier (fromFile, specifier) {
  const clean = specifier.replace(/[?#].*$/, '')
  const absolute = resolve(dirname(join(PLUGIN_ROOT, fromFile)), clean)
  const srcRelative = relative(PLUGIN_ROOT, absolute).split(sep).join('/')
  return srcRelative.startsWith('src/') ? srcRelative : null
}

/** 候选路径：源码里 `.js` 后缀指向 `.ts` 源，另补目录 index。 */
function withExtensions (srcRelative) {
  const stem = srcRelative.replace(/\.(js|jsx|mjs|cjs)$/, '')
  const candidates = [srcRelative, stem]
  for (const extension of ['.ts', '.tsx', '.mts']) candidates.push(stem + extension)
  for (const extension of ['.ts', '.tsx']) candidates.push(`${stem}/index${extension}`)
  return candidates
}

/** 域公共面：`src/<域>/public.ts`，跨域 import 只允许落在这里。 */
function isPublicSurface (srcRelative) {
  return /^src\/[^/]+\/public\.tsx?$/.test(srcRelative)
}

/** 命中哪条登记例外。 */
function exceptionFor (violation) {
  return EXCEPTIONS.find((exception) => {
    if (exception.rule !== violation.rule) return false
    if (exception.file && exception.file !== violation.file) return false
    if (exception.from && exception.from !== violation.from) return false
    if (exception.to && exception.to !== violation.to) return false
    return true
  }) ?? null
}

/**
 * 扫描插件 src：返回未登记违规、已登记例外、以及登记了但当下已无命中的条目。
 * @param {{ strict?: boolean }} [options] `strict` 把已登记例外也计为违规。
 */
export function scanPlugin (options = {}) {
  const files = listSources(SRC_DIR).map(relOf)
  const found = []

  for (const file of files) {
    const masked = maskComments(readFileSync(join(PLUGIN_ROOT, file), 'utf8'))
    const imports = extractImports(masked)
    const domain = domainOf(file)

    for (const item of imports) {
      if (file === 'src/api.ts' && item.kind !== 'import-type' && item.kind !== 'export-type') {
        found.push({
          rule: 'api-purity',
          file,
          line: item.line,
          from: null,
          to: null,
          specifier: item.specifier,
          detail: `${item.kind} 会把运行时依赖带进 lib/types/api.js`
        })
      }
      if (!isRelative(item.specifier)) continue
      const target = resolveSpecifier(file, item.specifier)
      if (!target) continue

      if (!file.startsWith('src/knowledge/')) {
        const hit = withExtensions(target.replace(/^src\//, '')).find((candidate) =>
          KNOWLEDGE_INTERNALS.has(candidate.replace(/\.(ts|tsx|mts|js|jsx)$/, ''))
        )
        if (hit) {
          found.push({
            rule: 'knowledge-internal',
            file,
            line: item.line,
            from: domain,
            to: 'knowledge',
            specifier: item.specifier,
            detail: `src/${hit} 是 knowledge 域内部模块，公共实现见 src/shared/`
          })
        }
      }

      const targetDomain = domainOf(target)
      if (domain && targetDomain && domain !== targetDomain && !isPublicSurface(target)) {
        found.push({
          rule: 'cross-domain',
          file,
          line: item.line,
          from: domain,
          to: targetDomain,
          specifier: item.specifier,
          detail: `${domain} 域直接 import ${targetDomain} 域内部文件`
        })
      }
    }

    if (!LEGACY_ROOT_ALLOWED.test(file)) {
      for (const root of LEGACY_DATA_ROOTS) {
        const pattern = new RegExp(`(^|[^A-Za-z0-9_-])(${root})(?![A-Za-z0-9_:-])`, 'g')
        for (const match of masked.matchAll(pattern)) {
          if (!hasPathSemantics(masked, match, root)) continue
          found.push({
            rule: 'legacy-data-root',
            file,
            line: masked.slice(0, match.index).split('\n').length,
            from: domain,
            to: null,
            specifier: root,
            detail: `${root} 是旧数据根，只允许出现在设置与迁移文件`
          })
        }
      }
    }
  }

  const violations = []
  const exceptions = []
  const usedExceptions = new Set()
  for (const violation of found) {
    const exception = exceptionFor(violation)
    if (!exception) {
      violations.push(violation)
      continue
    }
    usedExceptions.add(exception)
    const entry = { ...violation, reason: exception.reason, registered: options.strict !== true }
    if (options.strict) violations.push(entry)
    else exceptions.push(entry)
  }

  const cleared = EXCEPTIONS.filter((exception) => !usedExceptions.has(exception))

  return { root: PLUGIN_ROOT, scanned: files.length, violations, exceptions, cleared }
}

function describeException (exception) {
  if (exception.from && exception.to) return `${exception.from} -> ${exception.to}`
  return exception.file
}

function formatHuman (report, { strict }) {
  const lines = [`智慧生态架构守卫 · 扫描 ${report.scanned} 个文件${strict ? '（strict：例外计为违规）' : ''}`]
  lines.push(`共享层放行：src/shared、src/capabilities、src/core、src/client、根级装配文件、src/api.ts、宿主包`)

  if (report.violations.length === 0) {
    lines.push('', '结果：通过，无新增违规')
  } else {
    lines.push('', `结果：${report.violations.length} 处违规`)
    const byRule = new Map()
    for (const violation of report.violations) {
      const bucket = byRule.get(violation.rule) ?? []
      bucket.push(violation)
      byRule.set(violation.rule, bucket)
    }
    for (const [rule, items] of byRule) {
      lines.push('', `[违规] ${RULE_TITLES[rule] ?? rule}（${items.length}）`)
      for (const item of items) {
        const edge = item.from && item.to ? `${item.from} -> ${item.to} ` : ''
        const note = item.registered ? '（已登记，strict 模式计入）' : ''
        lines.push(`  x ${item.file}:${item.line} ${edge}${item.specifier}${note}`)
        if (item.detail) lines.push(`    ${item.detail}`)
      }
    }
  }

  if (report.exceptions.length > 0) {
    const byReason = new Map()
    for (const item of report.exceptions) {
      const key = `${item.rule}|${item.from ?? ''}|${item.to ?? ''}|${item.reason}`
      const bucket = byReason.get(key) ?? []
      bucket.push(item)
      byReason.set(key, bucket)
    }
    lines.push('', `[例外] 已登记 ${report.exceptions.length} 处，不计入失败`)
    for (const [key, items] of byReason) {
      const [rule, from, to, reason] = key.split('|')
      const edge = from && to ? `${from} -> ${to}` : items[0].file
      lines.push(`  - ${RULE_TITLES[rule] ?? rule} · ${edge}（${items.length} 处）`)
      lines.push(`    ${reason}`)
      for (const item of items) lines.push(`      ${item.file}:${item.line} ${item.specifier}`)
    }
  }

  if (report.cleared.length > 0) {
    lines.push('', `[待清理] ${report.cleared.length} 条登记已无命中，可从 EXCEPTIONS 删除`)
    for (const exception of report.cleared) {
      lines.push(`  - ${RULE_TITLES[exception.rule] ?? exception.rule} · ${describeException(exception)}`)
    }
  }

  return lines.join('\n')
}

function printUsage () {
  console.log([
    '用法：node scripts/check-plugin-architecture.mjs [--json] [--strict] [--help]',
    '',
    '  --json     输出结构化 JSON（violations / exceptions / cleared / summary）',
    '  --strict   把已登记例外也计为违规，用于查看清零进度',
    '  --help     显示本说明',
    '',
    '退出码：未登记违规为 1，否则为 0；--strict 下只要有任何违规即为 1。'
  ].join('\n'))
}

function main (argv) {
  if (argv.includes('--help') || argv.includes('-h')) {
    printUsage()
    return 0
  }
  const strict = argv.includes('--strict')
  const report = scanPlugin({ strict })
  if (argv.includes('--json')) {
    console.log(JSON.stringify({
      ok: report.violations.length === 0,
      strict,
      root: report.root,
      scanned: report.scanned,
      rules: RULE_TITLES,
      violations: report.violations,
      exceptions: report.exceptions,
      cleared: report.cleared.map((exception) => ({
        rule: exception.rule,
        target: describeException(exception),
        reason: exception.reason
      })),
      summary: {
        violations: report.violations.length,
        exceptions: report.exceptions.length,
        cleared: report.cleared.length,
        byRule: report.violations.reduce((acc, item) => {
          acc[item.rule] = (acc[item.rule] ?? 0) + 1
          return acc
        }, {})
      }
    }, null, 2))
  } else {
    console.log(formatHuman(report, { strict }))
  }
  return report.violations.length === 0 ? 0 : 1
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(SELF)) {
  process.exitCode = main(process.argv.slice(2))
}
