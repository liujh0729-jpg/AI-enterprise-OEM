/**
 * 打包前校验内置的 douyin-open-cli。
 *
 * 用法：
 *   1. 把对应平台的可执行文件放到 runtime/vendor/douyin-open-cli/
 *      （Windows：douyin-open-cli.exe；macOS / Linux：douyin-open-cli）。
 *   2. 生成校验清单（记录 SHA-256 与大小）：
 *      node --import tsx/esm scripts/verify-douyin-cli.ts --write-sums
 *   3. 打包前校验（缺失 / 哈希不符 / 平台不对都会失败并给出原因）：
 *      node --import tsx/esm scripts/verify-douyin-cli.ts
 *
 * 该脚本只读写 vendor 目录，不下载任何文件；升级二进制请按官方指南。
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = join(process.cwd(), 'runtime', 'vendor', 'douyin-open-cli')
const exe = process.platform === 'win32' ? 'douyin-open-cli.exe' : 'douyin-open-cli'
const target = join(dir, exe)
const sumsFile = join(dir, 'SHA256SUMS')
const writeSums = process.argv.includes('--write-sums')

function fail (message: string): never {
  console.error(`[douyin-open-cli] ${message}`)
  process.exit(1)
}

if (!existsSync(target)) {
  fail(`缺少 ${exe}：请把对应平台的可执行文件放到 ${dir}（官方指南：https://lf-aihub.douyinpic.com/obj/developer/douyin-open-cli/douyin-open-cli-installation-guide.md）`)
}
const bytes = readFileSync(target)
if (bytes.length < 1024) fail(`${exe} 只有 ${bytes.length} 字节，不像是真实可执行文件`)
const hash = createHash('sha256').update(bytes).digest('hex')
const line = `${hash}  ${exe}  ${statSync(target).size}`

if (writeSums) {
  writeFileSync(sumsFile, line + '\n')
  console.log(`[douyin-open-cli] 已写入校验清单：${line}`)
  process.exit(0)
}

if (!existsSync(sumsFile)) fail('缺少 SHA256SUMS：先确认二进制无误后运行 --write-sums 生成清单')
const expected = readFileSync(sumsFile, 'utf8').trim().split(/\s+/)
if (expected[0] !== hash) fail(`SHA-256 不符：清单 ${expected[0]}，实际 ${hash}（二进制被替换过？确认后重新 --write-sums）`)
console.log(`[douyin-open-cli] 校验通过：${exe} · ${hash.slice(0, 12)}… · ${statSync(target).size} 字节`)
