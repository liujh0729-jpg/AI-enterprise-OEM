import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// 守卫脚本是 .mjs：这里只通过 node 子进程消费它的 CLI 契约（退出码 + JSON），
// 不直接 import，免得给包内 typecheck 引入无类型模块。
const PACKAGE_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const GUARD = join(PACKAGE_ROOT, 'scripts/check-plugin-architecture.mjs')

interface GuardIssue {
  rule: string
  file: string
  line: number
  specifier: string
  reason?: string
}

interface GuardReport {
  ok: boolean
  scanned: number
  violations: GuardIssue[]
  exceptions: GuardIssue[]
  cleared: Array<{ rule: string, target: string }>
  summary: { violations: number, exceptions: number, cleared: number }
}

function runGuard (root: string, args: string[] = [], script = GUARD): { status: number, report: GuardReport } {
  const result = spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: 'utf8' })
  const stdout = result.stdout ?? ''
  if (stdout === '') throw new Error(`架构守卫没有输出：${result.stderr ?? ''}`)
  return { status: result.status ?? -1, report: JSON.parse(stdout) as GuardReport }
}

/**
 * 在临时目录里搭一个只含源码的迷你插件，用来验证守卫真的能抓到各类违规。
 * 守卫按脚本所在位置定位插件根，所以必须跑副本，不能跑包内脚本。
 */
function withFixture (files: Record<string, string>, run: (root: string, script: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), 'awbotdsh-guard-'))
  try {
    for (const relative of Object.keys(files)) mkdirSync(dirname(join(root, relative)), { recursive: true })
    const script = join(root, 'scripts/check-plugin-architecture.mjs')
    mkdirSync(dirname(script), { recursive: true })
    writeFileSync(script, readFileSync(GUARD, 'utf8'))
    for (const [relative, content] of Object.entries(files)) writeFileSync(join(root, relative), content)
    run(root, script)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

const FIXTURE: Record<string, string> = {
  'src/api.ts': [
    "import type { A } from './world/x.ts'",
    "export type { B } from './world/x.ts'",
    "import { real } from './world/x.ts'",
    ''
  ].join('\n'),
  'src/daily/a.ts': [
    "import { strOf } from '../knowledge/narrow.ts'",
    'export const a = strOf',
    ''
  ].join('\n'),
  'src/scorecard/b.ts': [
    "import { x } from '../world/x.ts'",
    'export const b = x',
    ''
  ].join('\n'),
  'src/scorecard/c.ts': [
    "import { x } from '../world/public.ts'",
    'export const c = x',
    ''
  ].join('\n'),
  'src/world/public.ts': "export { x } from './x.ts'\n",
  'src/world/x.ts': [
    '// 注释里的 awbotdsh-insight 不算数据根',
    "import { join } from 'node:path'",
    'export const x = 1',
    // 纯字符串常量：对外平台标识、技能名、面板 id、消息命名空间，都不是数据根路径。
    "export const APP_PLATFORM = 'awbotdsh-insight'",
    "export const skillName = 'awbotdsh-intelligent-work'",
    "export const panel = 'awbotdsh-intelligent-work-daily'",
    "export const ns = 'awbotdsh-marketing:ready'",
    // 路径用法仍要报：赋值给 dir 类变量、path.join 拼接、路径片段。
    "export const dir = 'awbotdsh-intelligent-work'",
    "export const dataRoot = join(home, 'awbotdsh-insight')",
    'export const worldPath = `awbotdsh-insight/world.sqlite`',
    'export const segment = `${home}/awbotdsh-marketing`',
    ''
  ].join('\n'),
  'src/knowledge/narrow.ts': 'export const strOf = 1\n',
  'src/settings.ts': "export const LEGACY = 'awbotdsh-insight'\n",
  'src/index.ts': ["import { a } from './daily/a.ts'", 'export const root = a', ''].join('\n')
}

describe('plugin architecture guard', () => {
  it('src/api.ts 的模块依赖全部是类型 import', () => {
    const source = readFileSync(join(PACKAGE_ROOT, 'src/api.ts'), 'utf8')
    // 只看真正带模块说明符的语句：`export const` 与接口方法名 `import(...)` 不算依赖。
    const moduleLines = source.split(/\r?\n/).filter((line) => /\bfrom\s*['"]/.test(line))
    expect(moduleLines.length).toBeGreaterThan(0)
    for (const line of moduleLines) expect(line.trim()).toMatch(/^(import|export)\s+type\b/)
    expect(source).not.toMatch(/\brequire\s*\(\s*['"]/)
    expect(source).not.toMatch(/\bimport\s*\(\s*['"]/)
    expect(source).not.toMatch(/^\s*import\s*['"]/m)
  })

  it('当前源码树没有未登记违规', () => {
    const { status, report } = runGuard(PACKAGE_ROOT, ['--json'])
    expect(report.violations, JSON.stringify(report.violations, null, 2)).toEqual([])
    expect(report.scanned).toBeGreaterThan(100)
    expect(status).toBe(0)
  })

  it('已登记例外条目可追溯到规则与理由', () => {
    const { report } = runGuard(PACKAGE_ROOT, ['--json'])
    for (const exception of report.exceptions) {
      expect(exception.reason, `${exception.file} ${exception.specifier}`).toBeTruthy()
      expect(exception.file).toMatch(/^src\//)
    }
  })

  it('抓得到四类违规并以 1 退出', () => {
    withFixture(FIXTURE, (root, script) => {
      const { status, report } = runGuard(root, ['--json'], script)
      expect(status).toBe(1)
      const rules = new Set(report.violations.map((item) => item.rule))
      expect(rules).toEqual(new Set(['api-purity', 'knowledge-internal', 'cross-domain', 'legacy-data-root']))

      // 注释、纯常量（平台标识/技能名）、面板 id 长字面量、`:命名空间` 与设置文件都不算数据根；
      // 只有带路径语义的用法才报。
      const legacy = report.violations
        .filter((item) => item.rule === 'legacy-data-root')
        .sort((left, right) => left.line - right.line)
      expect(legacy.map((item) => item.file)).toEqual([
        'src/world/x.ts',
        'src/world/x.ts',
        'src/world/x.ts',
        'src/world/x.ts'
      ])
      expect(legacy.map((item) => item.line)).toEqual([8, 9, 10, 11])
      expect(legacy.map((item) => item.specifier)).toEqual([
        'awbotdsh-intelligent-work',
        'awbotdsh-insight',
        'awbotdsh-insight',
        'awbotdsh-marketing'
      ])

      // 根级装配文件与 shared 层不被当成域，因此不产生域间违规；
      // 经 `src/<域>/public.ts` 的跨域引用是显式公共面，也不算深层 import。
      const crossFiles = report.violations
        .filter((item) => item.rule === 'cross-domain')
        .map((item) => item.file)
        .sort()
      expect(crossFiles).toEqual(['src/daily/a.ts', 'src/scorecard/b.ts'])
    })
  })

  it('--strict 把已登记例外计入违规', () => {
    const { status, report } = runGuard(PACKAGE_ROOT, ['--json', '--strict'])
    expect(report.exceptions).toEqual([])
    expect(status).toBe(report.violations.length === 0 ? 0 : 1)
  })
})
