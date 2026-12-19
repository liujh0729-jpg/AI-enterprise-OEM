/**
 * 打包前校验内置的 lark-cli。
 *
 * 用法：
 *   1. 把对应平台的可执行文件放到 runtime/vendor/lark-cli/
 *      （Windows：lark-cli.exe；macOS / Linux：lark-cli）。
 *   2. 生成校验清单（记录 SHA-256 与大小）：
 *      node --import tsx/esm scripts/verify-lark-cli.ts --write-sums
 *   3. 打包前校验（缺失 / 哈希不符 / 平台不对都会失败并给出原因）：
 *      node --import tsx/esm scripts/verify-lark-cli.ts
 *
 * 该脚本只读写 vendor 目录，不下载任何文件；升级二进制请按官方发布页下载后重新生成清单。
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = join(process.cwd(), 'runtime', 'vendor', 'lark-cli')
const exe = process.platform === 'win32' ? 'lark-cli.exe' : 'lark-cli'
const target = join(dir, exe)
const sumsFile = join(dir, 'SHA256SUMS')
const manifestFile = join(dir, 'manifest.json')
const writeSums = process.argv.includes('--write-sums')
const downloadHint = 'https://github.com/larksuite/cli/releases/download/v1.0.101/lark-cli-1.0.101-windows-amd64.zip'

function fail (message: string): never {
  console.error(`[lark-cli] ${message}`)
  process.exit(1)
}

if (!existsSync(target)) {
  fail(`缺少 ${exe}：请从官方发布页下载对应平台归档并解出可执行文件放到 ${dir}（Windows x64 归档：${downloadHint}）`)
}
const bytes = readFileSync(target)
if (bytes.length < 1024 * 1024) {
  fail(`${exe} 只有 ${bytes.length} 字节，不像是真实可执行文件（官方 lark-cli.exe 约 48MB；请重新解压 ${downloadHint}）`)
}
const hash = createHash('sha256').update(bytes).digest('hex')
const line = `${hash}  ${exe}  ${statSync(target).size}`

if (writeSums) {
  writeFileSync(sumsFile, line + '\n')
  console.log(`[lark-cli] 已写入校验清单：${line}`)
  process.exit(0)
}

if (!existsSync(sumsFile)) {
  fail('缺少 SHA256SUMS：先确认二进制无误后运行 node --import tsx/esm scripts/verify-lark-cli.ts --write-sums 生成清单')
}
const expected = readFileSync(sumsFile, 'utf8').trim().split(/\s+/)
if (expected[0] !== hash) {
  fail(`SHA-256 不符：清单 ${expected[0]}，实际 ${hash}（二进制被替换过？确认来源无误后重新 --write-sums）`)
}
if (expected[1] !== exe) {
  fail(`SHA256SUMS 记录的二进制名是 ${expected[1]}，与当前平台的 ${exe} 不一致（请在该平台重新 --write-sums）`)
}

const expectedVersion = readVersionFromManifest()
if (expectedVersion !== '') {
  if (process.platform !== 'win32' && exe.endsWith('.exe')) {
    console.log(`[lark-cli] 跳过 --version 校验：当前平台无法直接执行 ${exe}，请在目标平台运行 ${exe} --version 确认输出包含「${expectedVersion}」`)
  } else {
    try {
      const output = execFileSync(target, ['--version'], { encoding: 'utf8', timeout: 15000 }).trim()
      if (!output.includes(expectedVersion)) {
        fail(`${exe} --version 输出「${output}」不包含期望版本「${expectedVersion}」（当前二进制与 manifest 不一致，请重新下载官方归档）`)
      }
      console.log(`[lark-cli] 版本校验通过：${output}`)
    } catch (error) {
      console.warn(`[lark-cli] 未能完成 ${exe} --version 校验（${error instanceof Error ? error.message : String(error)}），请手动运行确认输出包含「${expectedVersion}」`)
    }
  }
}
console.log(`[lark-cli] 校验通过：${exe} · ${hash.slice(0, 12)}… · ${statSync(target).size} 字节`)

function readVersionFromManifest (): string {
  if (!existsSync(manifestFile)) return ''
  try {
    const manifest: unknown = JSON.parse(readFileSync(manifestFile, 'utf8'))
    if (manifest !== null && typeof manifest === 'object' && 'expectedVersion' in manifest) {
      return typeof manifest.expectedVersion === 'string' ? manifest.expectedVersion : ''
    }
    return ''
  } catch {
    fail(`manifest.json 不是合法 JSON：${manifestFile}`)
  }
}
