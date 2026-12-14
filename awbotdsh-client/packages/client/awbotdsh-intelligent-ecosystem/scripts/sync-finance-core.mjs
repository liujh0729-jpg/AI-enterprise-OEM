#!/usr/bin/env node
/**
 * finance-core 镜像器：把根包 packages/finance-core/src 复制进插件 src/shared/finance-core.ts。
 *
 * 仓库根与 awbotdsh-client 是两个独立 pnpm workspace，插件不能 `workspace:*` 依赖根包，
 * 所以唯一真源留在根包，插件侧只保留这份构建期镜像。镜像内容与真源逐字节同源，
 * 文件头写入源哈希；`--check` 只比内容、绝不写文件，给 CI 与测试用。
 *
 * 用法：
 *   node awbotdsh-client/packages/client/awbotdsh-intelligent-ecosystem/scripts/sync-finance-core.mjs
 *   node .../sync-finance-core.mjs --check
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const pluginRoot = resolve(here, '..')
const repoRoot = resolve(pluginRoot, '../../../..')
const sourceRoot = join(repoRoot, 'packages/finance-core/src')
const sourceLabel = 'packages/finance-core/src'
const target = join(pluginRoot, 'src/shared/finance-core.ts')
const barrel = join(sourceRoot, 'index.ts')

/** 统一换行并去掉尾部空白，保证同一份真源在任何平台生成同一段文本。 */
function normalized(path) {
  return `${readFileSync(path, 'utf8').replace(/\r\n/g, '\n').trimEnd()}\n`
}

function fail(message) {
  console.error(message)
  process.exit(1)
}

if (!existsSync(barrel)) fail(`缺少真源入口 ${barrel}`)

// 桶文件只允许登记 `export * from './x'`；出现别的东西说明镜像器无法完整表达真源，直接报错而不是静默丢代码。
const moduleNames = []
for (const line of normalized(barrel).split('\n')) {
  const text = line.trim()
  if (!text || text.startsWith('//')) continue
  const match = /^export \* from '\.\/(.+)';?$/.exec(text)
  if (!match) fail(`${sourceLabel}/index.ts 出现无法镜像的语句：${text}`)
  moduleNames.push(match[1].replace(/\.js$/, ''))
}
if (!moduleNames.length) fail(`${sourceLabel}/index.ts 没有登记任何模块`)

const modules = moduleNames.map((name) => {
  const file = join(sourceRoot, `${name}.ts`)
  if (!existsSync(file)) fail(`缺少真源模块 ${file}`)
  const text = normalized(file)
  // 镜像是一个文件，相对引用无法内联；真源保持单模块时可镜像，否则先拆清依赖。
  if (/^(?:import|export)\b[^\n]*from '\.\/[^']*'$/m.test(text))
    fail(`${sourceLabel}/${name}.ts 含相对模块引用，无法镜像为单文件`)
  return { path: `${sourceLabel}/${name}.ts`, text }
})

const body = `${modules.map((module) => module.text.trimEnd()).join('\n\n')}\n`
const sourceHash = createHash('sha256').update(body).digest('hex')

const generated = `/**
 * GENERATED FILE — do not edit.
 *
 * 由根包 ${sourceLabel} 镜像生成。仓库根与 awbotdsh-client 是两个独立 pnpm workspace，
 * 插件不能 \`workspace:*\` 依赖根包，所以唯一真源在根包，本文件只是构建期镜像。
 * 重新生成：node awbotdsh-client/packages/client/awbotdsh-intelligent-ecosystem/scripts/sync-finance-core.mjs
 * 一致性由 tests/finance-core-sync.host.spec.ts 校验（--check）。
 *
 * sources:
${modules.map((module) => ` *   ${module.path}`).join('\n')}
 * source-sha256: ${sourceHash}
 */

${body}`

if (process.argv.includes('--check')) {
  const current = existsSync(target) ? readFileSync(target, 'utf8').replace(/\r\n/g, '\n') : null
  if (current !== generated) {
    fail('finance-core.ts 与根包不一致：请运行 sync-finance-core.mjs')
  }
  console.log(`finance-core.ts 与根包一致（source-sha256 ${sourceHash}）`)
} else {
  writeFileSync(target, generated)
  console.log(`已生成 ${target}（source-sha256 ${sourceHash}）`)
}
